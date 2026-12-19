\set ON_ERROR_STOP on

create role anon;
create role authenticated login password 'postgres';
create role service_role;

create schema auth;
create schema extensions;
create schema private;
create schema realtime;

create extension pgcrypto with schema extensions;

create table auth.users (
  id uuid primary key
);

create or replace function auth.uid()
returns uuid
language sql
stable
as $function$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
$function$;

create or replace function auth.jwt()
returns jsonb
language sql
stable
as $function$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb);
$function$;

create table public.links (
  user_a uuid not null references auth.users(id) on delete cascade,
  user_b uuid not null references auth.users(id) on delete cascade,
  constraint links_ordered check (user_a < user_b),
  primary key (user_a, user_b)
);

create table public.invitations (
  token_hash bytea primary key,
  owner_id uuid not null references auth.users(id) on delete cascade
);
create table private.device_registrations (
  user_id uuid primary key references auth.users(id) on delete cascade
);
create table realtime.messages (
  id bigint generated always as identity primary key,
  topic text not null,
  event text not null,
  payload jsonb not null,
  is_private boolean not null
);

create or replace function realtime.send(
  p_payload jsonb,
  p_event text,
  p_topic text,
  p_private boolean
)
returns void
language sql
set search_path = ''
as $function$
  insert into realtime.messages(topic, event, payload, is_private)
  values (p_topic, p_event, p_payload, p_private);
$function$;

create or replace function realtime.topic()
returns text
language sql
stable
as $function$
  select nullif(current_setting('realtime.topic', true), '');
$function$;

create or replace function private.derive_pairwise_surrogate_v1(
  p_viewer_id uuid,
  p_subject_id uuid
)
returns text
language sql
immutable
strict
set search_path = ''
as $function$
  select encode(
    extensions.hmac(
      convert_to('voicelink:contact-surrogate:v1:' || p_viewer_id::text || ':' || p_subject_id::text, 'UTF8'),
      decode(repeat('ab', 32), 'hex'),
      'sha256'
    ),
    'hex'
  );
$function$;

create or replace function private.derive_conversation_context_v1(
  p_user_a uuid,
  p_user_b uuid
)
returns text
language sql
immutable
strict
set search_path = ''
as $function$
  select encode(
    extensions.hmac(
      convert_to(
        'voicelink:conversation-context:v1:' ||
        least(p_user_a, p_user_b)::text || ':' ||
        greatest(p_user_a, p_user_b)::text,
        'UTF8'
      ),
      decode(repeat('ab', 32), 'hex'),
      'sha256'
    ),
    'hex'
  );
$function$;

insert into auth.users(id) values
  ('11111111-1111-4111-8111-111111111111'),
  ('22222222-2222-4222-8222-222222222222'),
  ('33333333-3333-4333-8333-333333333333');

insert into private.device_registrations(user_id) values
  ('11111111-1111-4111-8111-111111111111'),
  ('22222222-2222-4222-8222-222222222222');

insert into public.links(user_a, user_b)
values (
  '11111111-1111-4111-8111-111111111111',
  '22222222-2222-4222-8222-222222222222'
);

\ir ../supabase/migrations/20261218234034_pairwise_inbox_v2.sql

alter table realtime.messages enable row level security;
grant usage on schema realtime to authenticated;
grant select on realtime.messages to authenticated;
create policy realtime_read_own_inbox_topic
  on realtime.messages
  for select
  to authenticated
  using (realtime.topic() = 'inbox:' || auth.uid()::text);

do $tests$
declare
  v_a uuid := '11111111-1111-4111-8111-111111111111';
  v_b uuid := '22222222-2222-4222-8222-222222222222';
  v_c uuid := '33333333-3333-4333-8333-333333333333';
  v_a_surrogate text;
  v_b_surrogate text;
  v_a_context text;
  v_b_context text;
  v_a_role boolean;
  v_b_role boolean;
  v_map_index integer;
  v_map_surrogate text;
  v_unlinked boolean;
  v_unlinked_surrogate text;
  v_first record;
  v_duplicate record;
  v_second record;
  v_reverse record;
  v_inbox record;
  v_broadcast record;
  v_count integer;
  v_min_seq bigint;
  v_max_seq bigint;
  v_cursor bigint;
  v_invitation_id text;
  v_invitation_key_hash text;
  v_a_key_hash text;
  v_b_key_hash text;
begin
  perform set_config('request.jwt.claim.sub', v_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_a, 'is_anonymous', true)::text, true);
  select contact_surrogate, conversation_context, local_is_canonical_a
    into v_a_surrogate, v_a_context, v_a_role
  from public.get_pairwise_contacts_v2();

  if v_a_surrogate is null or v_a_context is null then
    raise exception 'A did not receive its pairwise contact';
  end if;

  perform set_config('request.jwt.claim.sub', v_b::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_b, 'is_anonymous', true)::text, true);
  select contact_surrogate, conversation_context, local_is_canonical_a
    into v_b_surrogate, v_b_context, v_b_role
  from public.get_pairwise_contacts_v2();

  if v_b_surrogate is null or v_b_context is null then
    raise exception 'B did not receive its pairwise contact';
  end if;
  if v_a_surrogate = v_b_surrogate then
    raise exception 'viewer-specific surrogates must differ';
  end if;
  if v_a_context <> v_b_context then
    raise exception 'conversation context must be shared';
  end if;
  if v_a_role = v_b_role then
    raise exception 'call-role bits must be complementary';
  end if;

  -- A new v2 invitation retains only a server-side hash-to-pair binding.
  perform set_config('request.jwt.claim.sub', v_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_a, 'is_anonymous', true)::text, true);
  v_invitation_id := public.create_pairwise_invitation_v2();
  v_invitation_key_hash := encode(extensions.digest(convert_to(v_invitation_id, 'UTF8'), 'sha256'), 'hex');

  perform set_config('request.jwt.claim.sub', v_b::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_b, 'is_anonymous', true)::text, true);
  select invitation_key_hash into v_b_key_hash
  from public.redeem_pairwise_invitation_v2(v_invitation_id);
  if v_b_key_hash <> v_invitation_key_hash then
    raise exception 'redeemer did not receive the expected non-secret invitation hash';
  end if;

  perform set_config('request.jwt.claim.sub', v_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_a, 'is_anonymous', true)::text, true);
  select invitation_key_hash into v_a_key_hash
  from public.get_pairwise_contacts_v2();
  if v_a_key_hash <> v_invitation_key_hash then
    raise exception 'inviter cannot match its local invitation secret to the pairwise contact';
  end if;

  if length(v_invitation_key_hash) <> 64 then
    raise exception 'invitation key hash must be 256-bit lowercase hex';
  end if;

  perform set_config('request.jwt.claim.sub', v_b::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_b, 'is_anonymous', true)::text, true);
  select invitation_key_hash into v_b_key_hash
  from public.get_pairwise_contacts_v2();
  if v_b_key_hash <> v_invitation_key_hash then
    raise exception 'both linked users did not receive the same invitation key hash';
  end if;

  perform set_config('request.jwt.claim.sub', v_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_a, 'is_anonymous', true)::text, true);
  select input_index, contact_surrogate
    into v_map_index, v_map_surrogate
  from public.map_legacy_pairwise_contacts_v1(array[v_b]::uuid[]);

  if v_map_index <> 1 or v_map_surrogate <> v_a_surrogate then
    raise exception 'legacy mapping did not preserve input order or surrogate';
  end if;

  select is_linked, contact_surrogate
    into v_unlinked, v_unlinked_surrogate
  from public.map_legacy_pairwise_contacts_v1(array[v_c]::uuid[]);

  if v_unlinked is distinct from false or v_unlinked_surrogate is not null then
    raise exception 'unlinked legacy contact was not returned as a non-identifying unresolved mapping';
  end if;

  select * into v_first
  from public.submit_pairwise_message_v1(
    v_a_surrogate,
    v_a_context,
    1,
    jsonb_build_object('version', 2, 'ciphertext', 'a-to-b-1', 'nonce', 'n1')
  );

  select * into v_duplicate
  from public.submit_pairwise_message_v1(
    v_a_surrogate,
    v_a_context,
    1,
    jsonb_build_object('version', 2, 'ciphertext', 'a-to-b-1', 'nonce', 'n1')
  );

  if v_first.message_id <> v_duplicate.message_id
     or v_first.recipient_seq <> v_duplicate.recipient_seq then
    raise exception 'exact retry did not return the original row';
  end if;

  begin
    perform public.submit_pairwise_message_v1(
      v_a_surrogate,
      v_a_context,
      1,
      jsonb_build_object('version', 2, 'ciphertext', 'different-payload', 'nonce', 'n1')
    );
    raise exception 'expected idempotency conflict was not raised';
  exception when sqlstate '23505' then
    null;
  end;

  select * into v_second
  from public.submit_pairwise_message_v1(
    v_a_surrogate,
    v_a_context,
    2,
    jsonb_build_object('version', 2, 'ciphertext', 'a-to-b-2', 'nonce', 'n2')
  );

  if v_second.recipient_seq <> v_first.recipient_seq + 1 then
    raise exception 'duplicate retry consumed a recipient sequence';
  end if;

  perform set_config('request.jwt.claim.sub', v_b::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_b, 'is_anonymous', true)::text, true);
  select count(*), min(recipient_seq), max(recipient_seq)
    into v_count, v_min_seq, v_max_seq
  from public.fetch_pairwise_inbox_v1(0, 50);

  if v_count <> 2 or v_min_seq <> 1 or v_max_seq <> 2 then
    raise exception 'B durable inbox pagination/sequence is incorrect';
  end if;

  select * into v_inbox
  from public.fetch_pairwise_inbox_v1(0, 50)
  order by recipient_seq
  limit 1;

  if v_inbox.sender_surrogate <> v_b_surrogate
     or v_inbox.conversation_context <> v_b_context then
    raise exception 'B did not receive its own view of sender identity';
  end if;

  v_cursor := public.get_pairwise_inbox_cursor_v1();
  if v_cursor <> 2 then
    raise exception 'B cursor did not match its recipient counter';
  end if;

  select count(*) into v_count
  from realtime.messages
  where topic = 'inbox:' || v_b::text and event = 'INSERT' and is_private;
  if v_count <> 2 then
    raise exception 'B should receive two private Realtime broadcasts';
  end if;

  for v_broadcast in
    select payload, topic, is_private
    from realtime.messages
    where topic = 'inbox:' || v_b::text and event = 'INSERT'
  loop
    if not v_broadcast.is_private then
      raise exception 'pairwise inbox broadcast must be private';
    end if;
    if v_broadcast.payload::text like '%' || v_a::text || '%'
       or v_broadcast.payload::text like '%' || v_b::text || '%' then
      raise exception 'Realtime payload contains a raw UUID';
    end if;
    if (v_broadcast.payload #> '{record}') ? 'sender_id'
       or (v_broadcast.payload #> '{record}') ? 'recipient_id' then
      raise exception 'Realtime record contains private UUID columns';
    end if;
  end loop;

  if has_table_privilege('authenticated', 'private.pairwise_inbox_messages', 'SELECT')
     or has_table_privilege('anon', 'private.pairwise_inbox_messages', 'SELECT') then
    raise exception 'private inbox table is directly readable by a client role';
  end if;

  perform set_config('request.jwt.claim.sub', v_b::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_b, 'is_anonymous', true)::text, true);
  select contact_surrogate, conversation_context
    into v_b_surrogate, v_b_context
  from public.get_pairwise_contacts_v2();

  select * into v_reverse
  from public.submit_pairwise_message_v1(
    v_b_surrogate,
    v_b_context,
    1,
    jsonb_build_object('version', 2, 'ciphertext', 'b-to-a-1', 'nonce', 'n3')
  );

  perform set_config('request.jwt.claim.sub', v_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_a, 'is_anonymous', true)::text, true);
  select * into v_inbox
  from public.fetch_pairwise_inbox_v1(0, 50)
  order by recipient_seq
  limit 1;

  if v_inbox.sender_surrogate <> v_a_surrogate then
    raise exception 'A did not receive its own view of B identity';
  end if;

  begin
    perform set_config('request.jwt.claim.sub', v_c::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', v_c, 'is_anonymous', true)::text, true);
    perform public.submit_pairwise_message_v1(
      v_a_surrogate,
      v_a_context,
      1,
      jsonb_build_object('version', 2, 'ciphertext', 'unauthorized', 'nonce', 'n4')
    );
    raise exception 'unlinked C unexpectedly sent a pairwise message';
  exception when sqlstate 'P0002' then
    null;
  end;

  raise notice 'PASS: pairwise inbox v2 schema, role mapping, legacy mapping, idempotency, durable cursor, sanitized private Broadcast, and both directions.';
end;
$tests$;

-- Test RLS from a real non-owner authenticated database connection. SET ROLE
-- inside a postgres-owned SECURITY DEFINER context would not prove this.
grant usage on schema auth to authenticated;
\setenv PGPASSWORD postgres
\connect postgres authenticated localhost 5432
select set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', false);
select set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","is_anonymous":true}', false);
select set_config('realtime.topic', 'inbox:22222222-2222-4222-8222-222222222222', false);
select current_user, session_user, auth.uid(), realtime.topic(), current_setting('row_security') as row_security, (select rolbypassrls from pg_roles where rolname = current_user) as bypass_rls, (select relrowsecurity from pg_class where oid = 'realtime.messages'::regclass) as rls_enabled;
do $rls$
declare
  v_count integer;
begin
  select count(*) into v_count from realtime.messages where topic = realtime.topic();
  if v_count <> 2 then
    raise exception 'own_topic_visibility_mismatch: expected 2, got %', v_count;
  end if;
end;
$rls$;

select set_config('realtime.topic', 'inbox:11111111-1111-4111-8111-111111111111', false);
do $rls$
declare
  v_count integer;
begin
  select count(*) into v_count from realtime.messages where topic = realtime.topic();
  if v_count <> 0 then
    raise exception 'cross_topic_visibility_mismatch: expected 0, got %', v_count;
  end if;
end;
$rls$;
 then
    raise exception 'invitation key hash must be 256-bit lowercase hex';
  end if;

  perform set_config('request.jwt.claim.sub', v_b::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_b, 'is_anonymous', true)::text, true);
  select invitation_key_hash into v_b_key_hash
  from public.get_pairwise_contacts_v2();
  if v_b_key_hash <> v_invitation_key_hash then
    raise exception 'both linked users did not receive the same invitation key hash';
  end if;

  perform set_config('request.jwt.claim.sub', v_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_a, 'is_anonymous', true)::text, true);
  select input_index, contact_surrogate
    into v_map_index, v_map_surrogate
  from public.map_legacy_pairwise_contacts_v1(array[v_b]::uuid[]);

  if v_map_index <> 1 or v_map_surrogate <> v_a_surrogate then
    raise exception 'legacy mapping did not preserve input order or surrogate';
  end if;

  select is_linked, contact_surrogate
    into v_unlinked, v_unlinked_surrogate
  from public.map_legacy_pairwise_contacts_v1(array[v_c]::uuid[]);

  if v_unlinked is distinct from false or v_unlinked_surrogate is not null then
    raise exception 'unlinked legacy contact was not returned as a non-identifying unresolved mapping';
  end if;

  select * into v_first
  from public.submit_pairwise_message_v1(
    v_a_surrogate,
    v_a_context,
    1,
    jsonb_build_object('version', 2, 'ciphertext', 'a-to-b-1', 'nonce', 'n1')
  );

  select * into v_duplicate
  from public.submit_pairwise_message_v1(
    v_a_surrogate,
    v_a_context,
    1,
    jsonb_build_object('version', 2, 'ciphertext', 'a-to-b-1', 'nonce', 'n1')
  );

  if v_first.message_id <> v_duplicate.message_id
     or v_first.recipient_seq <> v_duplicate.recipient_seq then
    raise exception 'exact retry did not return the original row';
  end if;

  begin
    perform public.submit_pairwise_message_v1(
      v_a_surrogate,
      v_a_context,
      1,
      jsonb_build_object('version', 2, 'ciphertext', 'different-payload', 'nonce', 'n1')
    );
    raise exception 'expected idempotency conflict was not raised';
  exception when sqlstate '23505' then
    null;
  end;

  select * into v_second
  from public.submit_pairwise_message_v1(
    v_a_surrogate,
    v_a_context,
    2,
    jsonb_build_object('version', 2, 'ciphertext', 'a-to-b-2', 'nonce', 'n2')
  );

  if v_second.recipient_seq <> v_first.recipient_seq + 1 then
    raise exception 'duplicate retry consumed a recipient sequence';
  end if;

  perform set_config('request.jwt.claim.sub', v_b::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_b, 'is_anonymous', true)::text, true);
  select count(*), min(recipient_seq), max(recipient_seq)
    into v_count, v_min_seq, v_max_seq
  from public.fetch_pairwise_inbox_v1(0, 50);

  if v_count <> 2 or v_min_seq <> 1 or v_max_seq <> 2 then
    raise exception 'B durable inbox pagination/sequence is incorrect';
  end if;

  select * into v_inbox
  from public.fetch_pairwise_inbox_v1(0, 50)
  order by recipient_seq
  limit 1;

  if v_inbox.sender_surrogate <> v_b_surrogate
     or v_inbox.conversation_context <> v_b_context then
    raise exception 'B did not receive its own view of sender identity';
  end if;

  v_cursor := public.get_pairwise_inbox_cursor_v1();
  if v_cursor <> 2 then
    raise exception 'B cursor did not match its recipient counter';
  end if;

  select count(*) into v_count
  from realtime.messages
  where topic = 'inbox:' || v_b::text and event = 'INSERT' and is_private;
  if v_count <> 2 then
    raise exception 'B should receive two private Realtime broadcasts';
  end if;

  for v_broadcast in
    select payload, topic, is_private
    from realtime.messages
    where topic = 'inbox:' || v_b::text and event = 'INSERT'
  loop
    if not v_broadcast.is_private then
      raise exception 'pairwise inbox broadcast must be private';
    end if;
    if v_broadcast.payload::text like '%' || v_a::text || '%'
       or v_broadcast.payload::text like '%' || v_b::text || '%' then
      raise exception 'Realtime payload contains a raw UUID';
    end if;
    if (v_broadcast.payload #> '{record}') ? 'sender_id'
       or (v_broadcast.payload #> '{record}') ? 'recipient_id' then
      raise exception 'Realtime record contains private UUID columns';
    end if;
  end loop;

  if has_table_privilege('authenticated', 'private.pairwise_inbox_messages', 'SELECT')
     or has_table_privilege('anon', 'private.pairwise_inbox_messages', 'SELECT') then
    raise exception 'private inbox table is directly readable by a client role';
  end if;

  perform set_config('request.jwt.claim.sub', v_b::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_b, 'is_anonymous', true)::text, true);
  select contact_surrogate, conversation_context
    into v_b_surrogate, v_b_context
  from public.get_pairwise_contacts_v2();

  select * into v_reverse
  from public.submit_pairwise_message_v1(
    v_b_surrogate,
    v_b_context,
    1,
    jsonb_build_object('version', 2, 'ciphertext', 'b-to-a-1', 'nonce', 'n3')
  );

  perform set_config('request.jwt.claim.sub', v_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_a, 'is_anonymous', true)::text, true);
  select * into v_inbox
  from public.fetch_pairwise_inbox_v1(0, 50)
  order by recipient_seq
  limit 1;

  if v_inbox.sender_surrogate <> v_a_surrogate then
    raise exception 'A did not receive its own view of B identity';
  end if;

  begin
    perform set_config('request.jwt.claim.sub', v_c::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', v_c, 'is_anonymous', true)::text, true);
    perform public.submit_pairwise_message_v1(
      v_a_surrogate,
      v_a_context,
      1,
      jsonb_build_object('version', 2, 'ciphertext', 'unauthorized', 'nonce', 'n4')
    );
    raise exception 'unlinked C unexpectedly sent a pairwise message';
  exception when sqlstate 'P0002' then
    null;
  end;

  raise notice 'PASS: pairwise inbox v2 schema, role mapping, legacy mapping, idempotency, durable cursor, sanitized private Broadcast, and both directions.';
end;
$tests$;

-- Test RLS from a real non-owner authenticated database connection. SET ROLE
-- inside a postgres-owned SECURITY DEFINER context would not prove this.
grant usage on schema auth to authenticated;
\setenv PGPASSWORD postgres
\connect postgres authenticated localhost 5432
select set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', false);
select set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","is_anonymous":true}', false);
select set_config('realtime.topic', 'inbox:22222222-2222-4222-8222-222222222222', false);
select current_user, session_user, auth.uid(), realtime.topic(), current_setting('row_security') as row_security, (select rolbypassrls from pg_roles where rolname = current_user) as bypass_rls, (select relrowsecurity from pg_class where oid = 'realtime.messages'::regclass) as rls_enabled;
do $rls$
declare
  v_count integer;
begin
  select count(*) into v_count from realtime.messages where topic = realtime.topic();
  if v_count <> 2 then
    raise exception 'own_topic_visibility_mismatch: expected 2, got %', v_count;
  end if;
end;
$rls$;

select set_config('realtime.topic', 'inbox:11111111-1111-4111-8111-111111111111', false);
do $rls$
declare
  v_count integer;
begin
  select count(*) into v_count from realtime.messages where topic = realtime.topic();
  if v_count <> 0 then
    raise exception 'cross_topic_visibility_mismatch: expected 0, got %', v_count;
  end if;
end;
$rls$;
