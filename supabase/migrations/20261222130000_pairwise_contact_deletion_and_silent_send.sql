-- Pairwise v2 permanent contact deletion and silent sends to unknown/deleted pairs.
-- No-pair sends return the ordinary acknowledgement shape without persisting data.

create or replace function public.submit_pairwise_message_v1(
  p_contact_surrogate text, p_sender_seq bigint, p_payload jsonb
)
returns table(message_id bigint, inbox_seq bigint, created_at timestamptz)
language plpgsql security definer set search_path to ''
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
     or length(p_payload->>'push_permission_ciphertext') not between 92 and 8192
     or (p_payload->>'push_permission_ciphertext') !~ '^v2[.][A-Za-z0-9_-]{1,8102}[.][A-Za-z0-9_-]{86}$') then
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
    -- The global sequence gap is indistinguishable from an ordinary rolled-back insert.
    -- There is no Inbox row, pair marker, counter, or delivery state for this request.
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
$function$;

create or replace function public.delete_pairwise_contact_v1(p_contact_surrogate text)
returns boolean
language plpgsql security definer set search_path to ''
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

  -- Idempotent success avoids turning this RPC into a deleted-pair lookup.
  if not found then return true; end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_user_a::text || ':' || v_user_b::text, 0)
  );

  delete from private.pairwise_inbox_messages m
  where (m.sender_id = v_user_a and m.recipient_id = v_user_b)
     or (m.sender_id = v_user_b and m.recipient_id = v_user_a);

  delete from private.pairwise_sender_counters c
  where (c.sender_id = v_user_a and c.recipient_id = v_user_b)
     or (c.sender_id = v_user_b and c.recipient_id = v_user_a);

  -- Remove diagnostic snapshots that explicitly contain either directional alias.
  delete from public.diagnostic_sessions d
  where d.user_id in (v_user_a, v_user_b)
    and (
      pg_catalog.strpos(coalesce(d.metadata::text, ''), v_surrogate_a) > 0
      or pg_catalog.strpos(coalesce(d.metadata::text, ''), v_surrogate_b) > 0
      or pg_catalog.strpos(coalesce(d.app_log, ''), v_surrogate_a) > 0
      or pg_catalog.strpos(coalesce(d.app_log, ''), v_surrogate_b) > 0
      or pg_catalog.strpos(coalesce(d.service_worker_log, ''), v_surrogate_a) > 0
      or pg_catalog.strpos(coalesce(d.service_worker_log, ''), v_surrogate_b) > 0
    );

  delete from private.pairwise_contacts p
  where p.user_a = v_user_a and p.user_b = v_user_b;

  return true;
end;
$function$;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;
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
    -- The global sequence gap is indistinguishable from an ordinary rolled-back insert.
    -- There is no Inbox row, pair marker, counter, or delivery state for this request.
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
$function$;

create or replace function public.delete_pairwise_contact_v1(p_contact_surrogate text)
returns boolean
language plpgsql security definer set search_path to ''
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

  -- Idempotent success avoids turning this RPC into a deleted-pair lookup.
  if not found then return true; end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_user_a::text || ':' || v_user_b::text, 0)
  );

  delete from private.pairwise_inbox_messages m
  where (m.sender_id = v_user_a and m.recipient_id = v_user_b)
     or (m.sender_id = v_user_b and m.recipient_id = v_user_a);

  delete from private.pairwise_sender_counters c
  where (c.sender_id = v_user_a and c.recipient_id = v_user_b)
     or (c.sender_id = v_user_b and c.recipient_id = v_user_a);

  -- Remove diagnostic snapshots that explicitly contain either directional alias.
  delete from public.diagnostic_sessions d
  where d.user_id in (v_user_a, v_user_b)
    and (
      pg_catalog.strpos(coalesce(d.metadata::text, ''), v_surrogate_a) > 0
      or pg_catalog.strpos(coalesce(d.metadata::text, ''), v_surrogate_b) > 0
      or pg_catalog.strpos(coalesce(d.app_log, ''), v_surrogate_a) > 0
      or pg_catalog.strpos(coalesce(d.app_log, ''), v_surrogate_b) > 0
      or pg_catalog.strpos(coalesce(d.service_worker_log, ''), v_surrogate_a) > 0
      or pg_catalog.strpos(coalesce(d.service_worker_log, ''), v_surrogate_b) > 0
    );

  delete from private.pairwise_contacts p
  where p.user_a = v_user_a and p.user_b = v_user_b;

  return true;
end;
$function$;

revoke all on function public.delete_pairwise_contact_v1(text) from public, anon, authenticated;
grant execute on function public.delete_pairwise_contact_v1(text) to authenticated;
