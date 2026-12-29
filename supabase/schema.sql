-- VoiceLink application schema snapshot
-- Canonical VoiceLink schema snapshot; parity checked against project lcmccpecmtnqknthtijl on 2026-12-25.
-- Run once in the SQL Editor of a fresh Supabase project.
-- Supabase-managed schemas (auth, realtime, storage, vault, extensions) are not recreated here.
-- This script creates only VoiceLink-owned objects and assumes the standard Supabase Auth and Realtime services.

create extension if not exists pgcrypto with schema extensions;
create extension if not exists "uuid-ossp" with schema extensions;

create schema private authorization postgres;
grant usage on schema public to anon, authenticated, service_role;

create table private.pairwise_contacts (
  user_a uuid not null,
  user_b uuid not null,
  user_a_surrogate_for_b text not null,
  user_b_surrogate_for_a text not null,
  constraint pairwise_contacts_pair_pk primary key (user_a, user_b),
  constraint pairwise_contacts_distinct_users check (user_a < user_b),
  constraint pairwise_contacts_surrogate_a_for_b_format check (user_a_surrogate_for_b ~ '^[0-9a-f]{16}$'),
  constraint pairwise_contacts_surrogate_b_for_a_format check (user_b_surrogate_for_a ~ '^[0-9a-f]{16}$'),
  constraint pairwise_contacts_user_a_fkey foreign key (user_a) references auth.users(id) on delete cascade,
  constraint pairwise_contacts_user_b_fkey foreign key (user_b) references auth.users(id) on delete cascade
);
comment on table private.pairwise_contacts is 'Canonical server-only pair relationships for the pairwise surrogate identity protocol. Client-facing RPCs expose only viewer-specific surrogates.';

create table private.pairwise_inbox_counters (
  recipient_id uuid not null,
  last_inbox_seq bigint not null default 0,
  constraint pairwise_recipient_counters_pkey primary key (recipient_id),
  constraint pairwise_recipient_counters_last_seq_check check (last_inbox_seq >= 0),
  constraint pairwise_recipient_counters_recipient_id_fkey foreign key (recipient_id) references auth.users(id) on delete cascade
);

create table private.pairwise_inbox_messages (
  message_id bigint generated always as identity,
  sender_id uuid not null,
  recipient_id uuid not null,
  sender_seq bigint not null,
  inbox_seq bigint not null,
  payload jsonb not null,
  created_at timestamptz not null default clock_timestamp(),
  constraint pairwise_inbox_messages_pkey primary key (message_id),
  constraint pairwise_inbox_distinct_users check (sender_id <> recipient_id),
  constraint pairwise_inbox_sender_seq_nonnegative check (sender_seq >= 0),
  constraint pairwise_inbox_inbox_seq_nonnegative check (inbox_seq >= 0),
  constraint pairwise_inbox_messages_payload_check check (jsonb_typeof(payload) = 'object' and octet_length(payload::text) <= 65536),
  constraint pairwise_inbox_sender_seq_unique unique (sender_id, recipient_id, sender_seq),
  constraint pairwise_inbox_inbox_seq_unique unique (recipient_id, inbox_seq),
  constraint pairwise_inbox_messages_sender_id_fkey foreign key (sender_id) references auth.users(id) on delete cascade,
  constraint pairwise_inbox_messages_recipient_id_fkey foreign key (recipient_id) references auth.users(id) on delete cascade
);
comment on table private.pairwise_inbox_messages is 'Durable pairwise Inbox. Peer UUIDs are server-only; client-facing RPCs expose only recipient-view surrogates.';
comment on column private.pairwise_inbox_messages.sender_seq is 'Per-sender-to-recipient transport sequence; random uint24 start then increments by one.';
comment on column private.pairwise_inbox_messages.inbox_seq is 'Recipient-wide Inbox pagination sequence; server-generated random uint24 start then increments by one.';

create table private.pairwise_invitation_bindings (
  token_hash bytea not null,
  owner_id uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  invitation_payload jsonb not null default '{}'::jsonb,
  constraint pairwise_invitation_bindings_pkey primary key (token_hash),
  constraint pairwise_invitation_bindings_token_hash_check check (octet_length(token_hash) = 32),
  constraint pairwise_invitation_payload_object_check check (jsonb_typeof(invitation_payload) = 'object'),
  constraint pairwise_invitation_payload_size_check check (char_length(invitation_payload::text) <= 512),
  constraint pairwise_invitation_bindings_owner_id_fkey foreign key (owner_id) references auth.users(id) on delete cascade
);
comment on table private.pairwise_invitation_bindings is 'Server-only one-time pairwise invitation hashes and redeemed pair bindings.';

create table private.pairwise_sender_counters (
  sender_id uuid not null,
  recipient_id uuid not null,
  last_sender_seq bigint not null,
  constraint pairwise_sender_counters_pkey primary key (sender_id, recipient_id),
  constraint pairwise_sender_counter_distinct_users check (sender_id <> recipient_id),
  constraint pairwise_sender_counters_last_sender_seq_check check (last_sender_seq >= 0),
  constraint pairwise_sender_counters_sender_id_fkey foreign key (sender_id) references auth.users(id) on delete cascade,
  constraint pairwise_sender_counters_recipient_id_fkey foreign key (recipient_id) references auth.users(id) on delete cascade
);

create table public.diagnostic_sessions (
  id bigint generated by default as identity,
  user_id uuid not null,
  created_at timestamptz not null default now(),
  captured_at timestamptz not null,
  app_version text,
  metadata jsonb not null default '{}'::jsonb,
  app_log text not null default '',
  service_worker_log text not null default '',
  constraint diagnostic_sessions_pkey primary key (id),
  constraint diagnostic_sessions_metadata_size check (octet_length(metadata::text) <= 16384),
  constraint diagnostic_sessions_app_log_size check (octet_length(app_log) <= 65536),
  constraint diagnostic_sessions_sw_log_size check (octet_length(service_worker_log) <= 65536),
  constraint diagnostic_sessions_user_id_fkey foreign key (user_id) references auth.users(id) on delete cascade
);
comment on table public.diagnostic_sessions is 'Private per-user diagnostic snapshots uploaded when the VoiceLink diagnostics screen is opened. Contains technical logs and browser metadata only.';

create index pairwise_inbox_cursor_idx on private.pairwise_inbox_messages (recipient_id, inbox_seq);
create index diagnostic_sessions_user_created_idx on public.diagnostic_sessions (user_id, created_at desc);

alter table private.pairwise_contacts enable row level security;
alter table private.pairwise_inbox_counters enable row level security;
alter table private.pairwise_inbox_messages enable row level security;
alter table private.pairwise_invitation_bindings enable row level security;
alter table private.pairwise_sender_counters enable row level security;
alter table public.diagnostic_sessions enable row level security;

create policy diagnostic_sessions_insert_own on public.diagnostic_sessions
  for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy diagnostic_sessions_select_own on public.diagnostic_sessions
  for select to authenticated
  using (user_id = (select auth.uid()));

grant select, insert on table public.diagnostic_sessions to authenticated;

create or replace function private.resolve_pairwise_contact_v1(p_viewer_id uuid, p_contact_surrogate text)
returns table(peer_id uuid, sender_surrogate text, local_is_canonical_a boolean)
language plpgsql
security definer
set search_path to ''
as $function$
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
$function$;
comment on function private.resolve_pairwise_contact_v1(uuid,text) is
  'Resolves one already-known viewer-specific surrogate for a single pair; never enumerates or returns a contact list.';

create or replace function public.create_pairwise_invitation_with_payload_v1(
  p_owner_id uuid, p_invitation_hash text, p_invitation_payload jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path to ''
as $function$
begin
  if p_owner_id is null then
    raise exception 'owner_required' using errcode = '22023';
  end if;
  if p_invitation_hash is null or p_invitation_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid_invitation_hash' using errcode = '22023';
  end if;
  if p_invitation_payload is null
     or jsonb_typeof(p_invitation_payload) is distinct from 'object'
     or char_length(p_invitation_payload::text) > 512 then
    raise exception 'invalid_invitation_payload' using errcode = '22023';
  end if;
  insert into private.pairwise_invitation_bindings (token_hash, owner_id, invitation_payload)
  values (decode(p_invitation_hash, 'hex'), p_owner_id, p_invitation_payload);
end;
$function$;

create or replace function public.inspect_pairwise_invitation_for_service_v1(p_invitation_hash text, p_redeemer_id uuid)
returns text
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_owner uuid;
  v_surrogate text;
begin
  if p_redeemer_id is null or p_invitation_hash is null or length(p_invitation_hash) <> 64
     or p_invitation_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid_invitation_hash' using errcode = '22023';
  end if;
  select b.owner_id into v_owner
  from private.pairwise_invitation_bindings b
  where b.token_hash = decode(p_invitation_hash, 'hex');
  if v_owner is null then
    raise exception 'invitation_invalid_or_already_used' using errcode = 'P0001';
  end if;
  if v_owner = p_redeemer_id then
    raise exception 'cannot_redeem_own_invitation' using errcode = '22023';
  end if;
  select case
    when p_redeemer_id = p.user_a then p.user_b_surrogate_for_a
    else p.user_a_surrogate_for_b
  end into v_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(v_owner, p_redeemer_id)
    and p.user_b = greatest(v_owner, p_redeemer_id);
  return v_surrogate;
end;
$function$;

create or replace function public.revoke_pairwise_invitation_for_service_v1(
  p_invitation_hash text,
  p_owner_id uuid
)
returns boolean
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_deleted integer;
begin
  if p_owner_id is null then
    raise exception 'owner_required' using errcode = '22023';
  end if;
  if p_invitation_hash is null or p_invitation_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid_invitation_hash' using errcode = '22023';
  end if;

  delete from private.pairwise_invitation_bindings
  where token_hash = decode(p_invitation_hash, 'hex')
    and owner_id = p_owner_id;
  get diagnostics v_deleted = row_count;
  return v_deleted = 1;
end;
$function$;

create or replace function public.get_pairwise_invitation_payload_for_service_v1(p_invitation_hash text, p_redeemer_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_owner uuid;
  v_payload jsonb;
begin
  if p_redeemer_id is null or p_invitation_hash is null or length(p_invitation_hash) <> 64
     or p_invitation_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid_invitation_hash' using errcode = '22023';
  end if;
  select b.owner_id, b.invitation_payload
    into v_owner, v_payload
  from private.pairwise_invitation_bindings b
  where b.token_hash = decode(p_invitation_hash, 'hex');
  if v_owner is null then
    raise exception 'invitation_invalid_or_already_used' using errcode = 'P0001';
  end if;
  if v_owner = p_redeemer_id then
    raise exception 'cannot_redeem_own_invitation' using errcode = '22023';
  end if;
  return jsonb_build_object('owner_id', v_owner, 'invitation_payload', v_payload);
end;
$function$;

create or replace function public.redeem_pairwise_invitation_for_service_v2(p_invitation_hash text, p_redeemer_id uuid)
returns table(owner_id uuid, contact_surrogate text, redeemer_surrogate_for_owner text, invitation_payload jsonb, pair_created boolean, local_is_canonical_a boolean)
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_owner uuid;
  v_hash bytea;
  v_payload jsonb;
  v_pair private.pairwise_contacts%rowtype;
  v_surrogate_a text;
  v_surrogate_b text;
  v_actual_redeemer_surrogate text;
  v_pair_created boolean := false;
begin
  if p_redeemer_id is null or p_invitation_hash is null or length(p_invitation_hash) <> 64
     or p_invitation_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid_invitation_hash' using errcode = '22023';
  end if;
  v_hash := decode(p_invitation_hash, 'hex');
  select b.owner_id, b.invitation_payload
    into v_owner, v_payload
  from private.pairwise_invitation_bindings b
  where b.token_hash = v_hash
  for update;
  if v_owner is null then
    raise exception 'invitation_invalid_or_already_used' using errcode = 'P0001';
  end if;
  if v_owner = p_redeemer_id then
    raise exception 'cannot_redeem_own_invitation' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      least(v_owner, p_redeemer_id)::text || ':' || greatest(v_owner, p_redeemer_id)::text,
      0
    )
  );
  select * into v_pair
  from private.pairwise_contacts p
  where p.user_a = least(v_owner, p_redeemer_id)
    and p.user_b = greatest(v_owner, p_redeemer_id)
  for update;
  if not found then
    v_surrogate_a := encode(extensions.gen_random_bytes(8), 'hex');
    v_surrogate_b := encode(extensions.gen_random_bytes(8), 'hex');
    insert into private.pairwise_contacts(
      user_a, user_b, user_a_surrogate_for_b, user_b_surrogate_for_a
    ) values (
      least(v_owner, p_redeemer_id),
      greatest(v_owner, p_redeemer_id),
      v_surrogate_a,
      v_surrogate_b
    )
    returning * into v_pair;
    v_pair_created := true;
  end if;
  v_actual_redeemer_surrogate := case
    when v_owner = v_pair.user_a then v_pair.user_b_surrogate_for_a
    else v_pair.user_a_surrogate_for_b
  end;
  delete from private.pairwise_invitation_bindings b
  where b.token_hash = v_hash;
  if not found then
    raise exception 'invitation_invalid_or_already_used' using errcode = 'P0001';
  end if;
  return query select
    v_owner,
    case when p_redeemer_id = v_pair.user_a
      then v_pair.user_b_surrogate_for_a
      else v_pair.user_a_surrogate_for_b
    end,
    v_actual_redeemer_surrogate,
    v_payload,
    v_pair_created,
    (p_redeemer_id = v_pair.user_a);
end;
$function$;

create or replace function public.resolve_pairwise_push_permission_target_v1(p_sender_id uuid, p_contact_surrogate text)
returns table(recipient_id uuid, sender_surrogate_for_recipient text)
language plpgsql
security definer
set search_path to ''
as $function$
begin
  if p_sender_id is null then
    raise exception 'authentication_required' using errcode = '28000';
  end if;
  return query
  select
    r.peer_id,
    case
      when p.user_a = p_sender_id then p.user_b_surrogate_for_a
      else p.user_a_surrogate_for_b
    end
  from private.resolve_pairwise_contact_v1(p_sender_id, p_contact_surrogate) r
  join private.pairwise_contacts p
    on p.user_a = least(p_sender_id, r.peer_id)
   and p.user_b = greatest(p_sender_id, r.peer_id);
end;
$function$;

create or replace function public.fetch_pairwise_inbox_v1(p_after_inbox_seq bigint default '-1'::integer, p_limit integer default 500)
returns table(message_id bigint, inbox_seq bigint, sender_surrogate text, sender_seq bigint, payload jsonb, created_at timestamptz)
language plpgsql
security definer
set search_path to ''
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
  return query
    select m.message_id, m.inbox_seq,
      case when p.user_a = m.sender_id then p.user_a_surrogate_for_b else p.user_b_surrogate_for_a end,
      m.sender_seq, m.payload, m.created_at
    from private.pairwise_inbox_messages m
    join private.pairwise_contacts p
      on p.user_a = least(m.sender_id, m.recipient_id)
     and p.user_b = greatest(m.sender_id, m.recipient_id)
    where m.recipient_id = v_viewer_id and m.inbox_seq > p_after_inbox_seq
    order by m.inbox_seq asc limit v_limit;
end;
$function$;

create or replace function public.delete_pairwise_contact_v1(p_contact_surrogate text)
returns boolean
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_user_id uuid := auth.uid();
  v_user_a uuid;
  v_user_b uuid;
  v_surrogate_a text;
  v_surrogate_b text;
begin
  if v_user_id is null then raise exception 'authentication_required' using errcode = '28000'; end if;
  if coalesce(auth.jwt()->>'is_anonymous', 'false') <> 'true' then
    raise exception 'anonymous_user_required' using errcode = '42501';
  end if;
  if p_contact_surrogate is null or p_contact_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_contact' using errcode = '22023';
  end if;
  select p.user_a, p.user_b, p.user_a_surrogate_for_b, p.user_b_surrogate_for_a
    into v_user_a, v_user_b, v_surrogate_a, v_surrogate_b
  from private.pairwise_contacts p
  where (p.user_a = v_user_id and p.user_b_surrogate_for_a = p_contact_surrogate)
     or (p.user_b = v_user_id and p.user_a_surrogate_for_b = p_contact_surrogate)
  for update;
  if not found then return true; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_user_a::text || ':' || v_user_b::text, 0));
  delete from private.pairwise_inbox_messages m
  where (m.sender_id = v_user_a and m.recipient_id = v_user_b) or (m.sender_id = v_user_b and m.recipient_id = v_user_a);
  delete from private.pairwise_sender_counters c
  where (c.sender_id = v_user_a and c.recipient_id = v_user_b) or (c.sender_id = v_user_b and c.recipient_id = v_user_a);
  delete from realtime.messages rm
  where rm.topic in ('inbox:' || v_user_a::text, 'inbox:' || v_user_b::text)
    and (rm.payload #>> '{record,sender_surrogate}' = v_surrogate_a
      or rm.payload #>> '{record,sender_surrogate}' = v_surrogate_b
      or pg_catalog.strpos(rm.payload::text, v_surrogate_a) > 0
      or pg_catalog.strpos(rm.payload::text, v_surrogate_b) > 0);
  delete from private.pairwise_contacts p where p.user_a = v_user_a and p.user_b = v_user_b;
  return true;
end;
$function$;

create or replace function public.submit_pairwise_message_v1(p_contact_surrogate text, p_sender_seq bigint, p_payload jsonb)
returns table(message_id bigint, inbox_seq bigint, created_at timestamptz)
language plpgsql
security definer
set search_path to ''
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
  v_item jsonb;
  v_item_count integer;
  v_item_types text[];
begin
  if v_sender_id is null then raise exception 'authentication_required' using errcode = '28000'; end if;
  if coalesce(auth.jwt()->>'is_anonymous', 'false') <> 'true' then
    raise exception 'anonymous_user_required' using errcode = '42501';
  end if;
  if p_sender_seq is null or p_sender_seq < 0 or p_sender_seq > 9223372036854775807 then
    raise exception 'invalid_sender_sequence' using errcode = '22023';
  end if;
  if p_payload is null or jsonb_typeof(p_payload) is distinct from 'object'
     or octet_length(p_payload::text) > 65536
     or p_payload->>'v' is distinct from '3'
     or jsonb_typeof(p_payload->'items') is distinct from 'array'
     or (p_payload - 'v' - 'items') <> '{}'::jsonb
     or p_payload ?| array['sender_id','recipient_id','from','to','user_id','peer_id','subscription_id','recipient_subscription_id'] then
    raise exception 'invalid_pairwise_envelope' using errcode = '22023';
  end if;
  v_item_count := jsonb_array_length(p_payload->'items');
  if v_item_count < 1 or v_item_count > 3 then
    raise exception 'invalid_pairwise_payload_item_count' using errcode = '22023';
  end if;
  select array_agg(item->>'type' order by ordinality)
    into v_item_types
  from jsonb_array_elements(p_payload->'items') with ordinality as items(item, ordinality);
  if not (
    (v_item_count = 1 and v_item_types[1] not in ('rotation','permissions'))
    or (v_item_count = 2 and (
      (v_item_types[1] = 'rotation' and v_item_types[2] not in ('rotation','permissions'))
      or (v_item_types[1] = 'permissions' and v_item_types[2] not in ('rotation','permissions'))
    ))
    or (v_item_count = 3 and v_item_types[1] = 'rotation'
      and v_item_types[2] = 'permissions' and v_item_types[3] not in ('rotation','permissions'))
  ) then
    raise exception 'invalid_pairwise_payload_item_order' using errcode = '22023';
  end if;
  for v_item in select value from jsonb_array_elements(p_payload->'items') loop
    if jsonb_typeof(v_item) is distinct from 'object'
       or (v_item - 'type' - 'v' - 'data') <> '{}'::jsonb
       or jsonb_typeof(v_item->'type') is distinct from 'string'
       or length(v_item->>'type') not between 1 and 64
       or translate(substr(v_item->>'type', 1, 1), 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', '') <> ''
       or translate(v_item->>'type', 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_', '') <> ''
       or jsonb_typeof(v_item->'v') is distinct from 'number'
       or v_item->>'v' is distinct from '1'
       or jsonb_typeof(v_item->'data') is distinct from 'string'
       or length(v_item->>'data') not between 40 and 60000
       or translate(v_item->>'data', 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-', '') <> '' then
      raise exception 'invalid_pairwise_payload_item' using errcode = '22023';
    end if;
  end loop;
  select
    case when p.user_a = v_sender_id then p.user_b else p.user_a end as peer_id,
    case when p.user_a = v_sender_id then p.user_a_surrogate_for_b else p.user_b_surrogate_for_a end as sender_surrogate
  into v_pair
  from private.pairwise_contacts p
  where (p.user_a = v_sender_id and p.user_b_surrogate_for_a = p_contact_surrogate)
     or (p.user_b = v_sender_id and p.user_a_surrogate_for_b = p_contact_surrogate)
  for update;
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or length(v_pair.sender_surrogate) <> 16
     or translate(v_pair.sender_surrogate, '0123456789abcdef', '') <> '' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
) then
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
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;

       or jsonb_typeof(v_item->'v') is distinct from 'number'
       or v_item->>'v' <> '1'
       or jsonb_typeof(v_item->'data') is distinct from 'string'
       or (v_item->>'data') !~ '^[A-Za-z0-9_-]{40,60000}
  select
    case when p.user_a = v_sender_id then p.user_b else p.user_a end as peer_id,
    case when p.user_a = v_sender_id then p.user_a_surrogate_for_b else p.user_b_surrogate_for_a end as sender_surrogate
  into v_pair
  from private.pairwise_contacts p
  where (p.user_a = v_sender_id and p.user_b_surrogate_for_a = p_contact_surrogate)
     or (p.user_b = v_sender_id and p.user_a_surrogate_for_b = p_contact_surrogate)
  for update;
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
) then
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
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
 then
      raise exception 'invalid_pairwise_payload_item' using errcode = '22023';
    end if;
  end loop;
  select
    case when p.user_a = v_sender_id then p.user_b else p.user_a end as peer_id,
    case when p.user_a = v_sender_id then p.user_a_surrogate_for_b else p.user_b_surrogate_for_a end as sender_surrogate
  into v_pair
  from private.pairwise_contacts p
  where (p.user_a = v_sender_id and p.user_b_surrogate_for_a = p_contact_surrogate)
     or (p.user_b = v_sender_id and p.user_a_surrogate_for_b = p_contact_surrogate)
  for update;
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
) then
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
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
 then
      raise exception 'invalid_pairwise_payload_item' using errcode = '22023';
    end if;
  end loop;
  select
    case when p.user_a = v_sender_id then p.user_b else p.user_a end as peer_id,
    case when p.user_a = v_sender_id then p.user_a_surrogate_for_b else p.user_b_surrogate_for_a end as sender_surrogate
  into v_pair
  from private.pairwise_contacts p
  where (p.user_a = v_sender_id and p.user_b_surrogate_for_a = p_contact_surrogate)
     or (p.user_b = v_sender_id and p.user_a_surrogate_for_b = p_contact_surrogate)
  for update;
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
) then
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
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;

       or jsonb_typeof(v_item->'v') is distinct from 'number'
       or v_item->>'v' <> '1'
       or jsonb_typeof(v_item->'data') is distinct from 'string'
       or (v_item->>'data') !~ '^[A-Za-z0-9_-]{40,60000}
  select
    case when p.user_a = v_sender_id then p.user_b else p.user_a end as peer_id,
    case when p.user_a = v_sender_id then p.user_a_surrogate_for_b else p.user_b_surrogate_for_a end as sender_surrogate
  into v_pair
  from private.pairwise_contacts p
  where (p.user_a = v_sender_id and p.user_b_surrogate_for_a = p_contact_surrogate)
     or (p.user_b = v_sender_id and p.user_a_surrogate_for_b = p_contact_surrogate)
  for update;
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
) then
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
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
 then
      raise exception 'invalid_pairwise_payload_item' using errcode = '22023';
    end if;
  end loop;
  select
    case when p.user_a = v_sender_id then p.user_b else p.user_a end as peer_id,
    case when p.user_a = v_sender_id then p.user_a_surrogate_for_b else p.user_b_surrogate_for_a end as sender_surrogate
  into v_pair
  from private.pairwise_contacts p
  where (p.user_a = v_sender_id and p.user_b_surrogate_for_a = p_contact_surrogate)
     or (p.user_b = v_sender_id and p.user_a_surrogate_for_b = p_contact_surrogate)
  for update;
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
) then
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
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
)
       or jsonb_typeof(v_item->'v') is distinct from 'number'
       or v_item->>'v' is distinct from '1'
       or jsonb_typeof(v_item->'data') is distinct from 'string'
       or length(v_item->>'data') not between 40 and 60000
       or (v_item->>'data') !~ '^[A-Za-z0-9_-]+
      raise exception 'invalid_pairwise_payload_item' using errcode = '22023';
    end if;
  end loop;
  select
    case when p.user_a = v_sender_id then p.user_b else p.user_a end as peer_id,
    case when p.user_a = v_sender_id then p.user_a_surrogate_for_b else p.user_b_surrogate_for_a end as sender_surrogate
  into v_pair
  from private.pairwise_contacts p
  where (p.user_a = v_sender_id and p.user_b_surrogate_for_a = p_contact_surrogate)
     or (p.user_b = v_sender_id and p.user_a_surrogate_for_b = p_contact_surrogate)
  for update;
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
) then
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
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;

       or jsonb_typeof(v_item->'v') is distinct from 'number'
       or v_item->>'v' <> '1'
       or jsonb_typeof(v_item->'data') is distinct from 'string'
       or (v_item->>'data') !~ '^[A-Za-z0-9_-]{40,60000}
  select
    case when p.user_a = v_sender_id then p.user_b else p.user_a end as peer_id,
    case when p.user_a = v_sender_id then p.user_a_surrogate_for_b else p.user_b_surrogate_for_a end as sender_surrogate
  into v_pair
  from private.pairwise_contacts p
  where (p.user_a = v_sender_id and p.user_b_surrogate_for_a = p_contact_surrogate)
     or (p.user_b = v_sender_id and p.user_a_surrogate_for_b = p_contact_surrogate)
  for update;
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
) then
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
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
 then
      raise exception 'invalid_pairwise_payload_item' using errcode = '22023';
    end if;
  end loop;
  select
    case when p.user_a = v_sender_id then p.user_b else p.user_a end as peer_id,
    case when p.user_a = v_sender_id then p.user_a_surrogate_for_b else p.user_b_surrogate_for_a end as sender_surrogate
  into v_pair
  from private.pairwise_contacts p
  where (p.user_a = v_sender_id and p.user_b_surrogate_for_a = p_contact_surrogate)
     or (p.user_b = v_sender_id and p.user_a_surrogate_for_b = p_contact_surrogate)
  for update;
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
) then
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
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
 then
      raise exception 'invalid_pairwise_payload_item' using errcode = '22023';
    end if;
  end loop;
  select
    case when p.user_a = v_sender_id then p.user_b else p.user_a end as peer_id,
    case when p.user_a = v_sender_id then p.user_a_surrogate_for_b else p.user_b_surrogate_for_a end as sender_surrogate
  into v_pair
  from private.pairwise_contacts p
  where (p.user_a = v_sender_id and p.user_b_surrogate_for_a = p_contact_surrogate)
     or (p.user_b = v_sender_id and p.user_a_surrogate_for_b = p_contact_surrogate)
  for update;
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
) then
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
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;

       or jsonb_typeof(v_item->'v') is distinct from 'number'
       or v_item->>'v' <> '1'
       or jsonb_typeof(v_item->'data') is distinct from 'string'
       or (v_item->>'data') !~ '^[A-Za-z0-9_-]{40,60000}
  select
    case when p.user_a = v_sender_id then p.user_b else p.user_a end as peer_id,
    case when p.user_a = v_sender_id then p.user_a_surrogate_for_b else p.user_b_surrogate_for_a end as sender_surrogate
  into v_pair
  from private.pairwise_contacts p
  where (p.user_a = v_sender_id and p.user_b_surrogate_for_a = p_contact_surrogate)
     or (p.user_b = v_sender_id and p.user_a_surrogate_for_b = p_contact_surrogate)
  for update;
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
) then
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
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
 then
      raise exception 'invalid_pairwise_payload_item' using errcode = '22023';
    end if;
  end loop;
  select
    case when p.user_a = v_sender_id then p.user_b else p.user_a end as peer_id,
    case when p.user_a = v_sender_id then p.user_a_surrogate_for_b else p.user_b_surrogate_for_a end as sender_surrogate
  into v_pair
  from private.pairwise_contacts p
  where (p.user_a = v_sender_id and p.user_b_surrogate_for_a = p_contact_surrogate)
     or (p.user_b = v_sender_id and p.user_a_surrogate_for_b = p_contact_surrogate)
  for update;
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
) then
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
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
) then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
) then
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
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;

       or jsonb_typeof(v_item->'v') is distinct from 'number'
       or v_item->>'v' <> '1'
       or jsonb_typeof(v_item->'data') is distinct from 'string'
       or (v_item->>'data') !~ '^[A-Za-z0-9_-]{40,60000}
  select
    case when p.user_a = v_sender_id then p.user_b else p.user_a end as peer_id,
    case when p.user_a = v_sender_id then p.user_a_surrogate_for_b else p.user_b_surrogate_for_a end as sender_surrogate
  into v_pair
  from private.pairwise_contacts p
  where (p.user_a = v_sender_id and p.user_b_surrogate_for_a = p_contact_surrogate)
     or (p.user_b = v_sender_id and p.user_a_surrogate_for_b = p_contact_surrogate)
  for update;
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
) then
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
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
 then
      raise exception 'invalid_pairwise_payload_item' using errcode = '22023';
    end if;
  end loop;
  select
    case when p.user_a = v_sender_id then p.user_b else p.user_a end as peer_id,
    case when p.user_a = v_sender_id then p.user_a_surrogate_for_b else p.user_b_surrogate_for_a end as sender_surrogate
  into v_pair
  from private.pairwise_contacts p
  where (p.user_a = v_sender_id and p.user_b_surrogate_for_a = p_contact_surrogate)
     or (p.user_b = v_sender_id and p.user_a_surrogate_for_b = p_contact_surrogate)
  for update;
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
) then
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
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
 then
      raise exception 'invalid_pairwise_payload_item' using errcode = '22023';
    end if;
  end loop;
  select
    case when p.user_a = v_sender_id then p.user_b else p.user_a end as peer_id,
    case when p.user_a = v_sender_id then p.user_a_surrogate_for_b else p.user_b_surrogate_for_a end as sender_surrogate
  into v_pair
  from private.pairwise_contacts p
  where (p.user_a = v_sender_id and p.user_b_surrogate_for_a = p_contact_surrogate)
     or (p.user_b = v_sender_id and p.user_a_surrogate_for_b = p_contact_surrogate)
  for update;
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
) then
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
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;

       or jsonb_typeof(v_item->'v') is distinct from 'number'
       or v_item->>'v' <> '1'
       or jsonb_typeof(v_item->'data') is distinct from 'string'
       or (v_item->>'data') !~ '^[A-Za-z0-9_-]{40,60000}
  select
    case when p.user_a = v_sender_id then p.user_b else p.user_a end as peer_id,
    case when p.user_a = v_sender_id then p.user_a_surrogate_for_b else p.user_b_surrogate_for_a end as sender_surrogate
  into v_pair
  from private.pairwise_contacts p
  where (p.user_a = v_sender_id and p.user_b_surrogate_for_a = p_contact_surrogate)
     or (p.user_b = v_sender_id and p.user_a_surrogate_for_b = p_contact_surrogate)
  for update;
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
) then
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
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
 then
      raise exception 'invalid_pairwise_payload_item' using errcode = '22023';
    end if;
  end loop;
  select
    case when p.user_a = v_sender_id then p.user_b else p.user_a end as peer_id,
    case when p.user_a = v_sender_id then p.user_a_surrogate_for_b else p.user_b_surrogate_for_a end as sender_surrogate
  into v_pair
  from private.pairwise_contacts p
  where (p.user_a = v_sender_id and p.user_b_surrogate_for_a = p_contact_surrogate)
     or (p.user_b = v_sender_id and p.user_a_surrogate_for_b = p_contact_surrogate)
  for update;
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
) then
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
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
)
       or jsonb_typeof(v_item->'v') is distinct from 'number'
       or v_item->>'v' is distinct from '1'
       or jsonb_typeof(v_item->'data') is distinct from 'string'
       or length(v_item->>'data') not between 40 and 60000
       or (v_item->>'data') !~ '^[A-Za-z0-9_-]+
      raise exception 'invalid_pairwise_payload_item' using errcode = '22023';
    end if;
  end loop;
  select
    case when p.user_a = v_sender_id then p.user_b else p.user_a end as peer_id,
    case when p.user_a = v_sender_id then p.user_a_surrogate_for_b else p.user_b_surrogate_for_a end as sender_surrogate
  into v_pair
  from private.pairwise_contacts p
  where (p.user_a = v_sender_id and p.user_b_surrogate_for_a = p_contact_surrogate)
     or (p.user_b = v_sender_id and p.user_a_surrogate_for_b = p_contact_surrogate)
  for update;
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
) then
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
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;

       or jsonb_typeof(v_item->'v') is distinct from 'number'
       or v_item->>'v' <> '1'
       or jsonb_typeof(v_item->'data') is distinct from 'string'
       or (v_item->>'data') !~ '^[A-Za-z0-9_-]{40,60000}
  select
    case when p.user_a = v_sender_id then p.user_b else p.user_a end as peer_id,
    case when p.user_a = v_sender_id then p.user_a_surrogate_for_b else p.user_b_surrogate_for_a end as sender_surrogate
  into v_pair
  from private.pairwise_contacts p
  where (p.user_a = v_sender_id and p.user_b_surrogate_for_a = p_contact_surrogate)
     or (p.user_b = v_sender_id and p.user_a_surrogate_for_b = p_contact_surrogate)
  for update;
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
) then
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
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
 then
      raise exception 'invalid_pairwise_payload_item' using errcode = '22023';
    end if;
  end loop;
  select
    case when p.user_a = v_sender_id then p.user_b else p.user_a end as peer_id,
    case when p.user_a = v_sender_id then p.user_a_surrogate_for_b else p.user_b_surrogate_for_a end as sender_surrogate
  into v_pair
  from private.pairwise_contacts p
  where (p.user_a = v_sender_id and p.user_b_surrogate_for_a = p_contact_surrogate)
     or (p.user_b = v_sender_id and p.user_a_surrogate_for_b = p_contact_surrogate)
  for update;
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
) then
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
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
 then
      raise exception 'invalid_pairwise_payload_item' using errcode = '22023';
    end if;
  end loop;
  select
    case when p.user_a = v_sender_id then p.user_b else p.user_a end as peer_id,
    case when p.user_a = v_sender_id then p.user_a_surrogate_for_b else p.user_b_surrogate_for_a end as sender_surrogate
  into v_pair
  from private.pairwise_contacts p
  where (p.user_a = v_sender_id and p.user_b_surrogate_for_a = p_contact_surrogate)
     or (p.user_b = v_sender_id and p.user_a_surrogate_for_b = p_contact_surrogate)
  for update;
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
) then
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
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;

       or jsonb_typeof(v_item->'v') is distinct from 'number'
       or v_item->>'v' <> '1'
       or jsonb_typeof(v_item->'data') is distinct from 'string'
       or (v_item->>'data') !~ '^[A-Za-z0-9_-]{40,60000}
  select
    case when p.user_a = v_sender_id then p.user_b else p.user_a end as peer_id,
    case when p.user_a = v_sender_id then p.user_a_surrogate_for_b else p.user_b_surrogate_for_a end as sender_surrogate
  into v_pair
  from private.pairwise_contacts p
  where (p.user_a = v_sender_id and p.user_b_surrogate_for_a = p_contact_surrogate)
     or (p.user_b = v_sender_id and p.user_a_surrogate_for_b = p_contact_surrogate)
  for update;
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
) then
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
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
 then
      raise exception 'invalid_pairwise_payload_item' using errcode = '22023';
    end if;
  end loop;
  select
    case when p.user_a = v_sender_id then p.user_b else p.user_a end as peer_id,
    case when p.user_a = v_sender_id then p.user_a_surrogate_for_b else p.user_b_surrogate_for_a end as sender_surrogate
  into v_pair
  from private.pairwise_contacts p
  where (p.user_a = v_sender_id and p.user_b_surrogate_for_a = p_contact_surrogate)
     or (p.user_b = v_sender_id and p.user_a_surrogate_for_b = p_contact_surrogate)
  for update;
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
) then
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
  if not found then
    v_message_id := nextval(pg_catalog.pg_get_serial_sequence('private.pairwise_inbox_messages', 'message_id'));
    v_inbox_seq := floor(random() * 16777216)::bigint;
    v_created_at := clock_timestamp();
    return query select v_message_id, v_inbox_seq, v_created_at;
    return;
  end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0)
  );
  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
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
$function$;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_sender_surrogate text;
begin
  select case
    when p.user_a = new.sender_id then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_sender_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(new.sender_id, new.recipient_id)
    and p.user_b = greatest(new.sender_id, new.recipient_id);
  if v_sender_surrogate is null then
    raise exception 'pairwise_broadcast_contact_missing' using errcode = 'P0002';
  end if;
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id,
      'inbox_seq', new.inbox_seq,
      'sender_surrogate', v_sender_surrogate,
      'sender_seq', new.sender_seq,
      'payload', new.payload,
      'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row execute function private.broadcast_pairwise_inbox_message_v1();

-- Match the live function grants. private schema itself remains inaccessible to API roles.
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated, service_role;
revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated, service_role;
-- Internal helper: callable only by its owner inside SECURITY DEFINER routines.

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid, text, jsonb) to service_role;

revoke all on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_pairwise_invitation_for_service_v1(text, uuid) to service_role;

revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text, uuid) to service_role;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid) to service_role;

revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid, text) to service_role;

revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
