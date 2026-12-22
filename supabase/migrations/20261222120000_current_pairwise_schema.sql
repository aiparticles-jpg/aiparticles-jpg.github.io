create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;



SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;


CREATE SCHEMA IF NOT EXISTS "private";


ALTER SCHEMA "private" OWNER TO "postgres";


CREATE SCHEMA IF NOT EXISTS "public";


ALTER SCHEMA "public" OWNER TO "pg_database_owner";


COMMENT ON SCHEMA "public" IS 'standard public schema';



CREATE OR REPLACE FUNCTION "private"."broadcast_pairwise_inbox_message_v1"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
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
$$;


ALTER FUNCTION "private"."broadcast_pairwise_inbox_message_v1"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."resolve_pairwise_contact_v1"("p_viewer_id" "uuid", "p_contact_surrogate" "text") RETURNS TABLE("peer_id" "uuid", "sender_surrogate" "text", "local_is_canonical_a" boolean)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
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
$_$;


ALTER FUNCTION "private"."resolve_pairwise_contact_v1"("p_viewer_id" "uuid", "p_contact_surrogate" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."create_pairwise_invitation_with_payload_v1"("p_owner_id" "uuid", "p_invitation_payload" "jsonb" DEFAULT '{}'::"jsonb") RETURNS "text"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
declare v_id text; v_hash bytea;
begin
  if p_owner_id is null then
    raise exception 'owner_required' using errcode='22023';
  end if;
  if p_invitation_payload is null
     or jsonb_typeof(p_invitation_payload) <> 'object'
     or char_length(p_invitation_payload::text) > 128 then
    raise exception 'invalid_invitation_payload' using errcode='22023';
  end if;
  if p_invitation_payload ? 'push_subscription_ciphertext' and
     (jsonb_typeof(p_invitation_payload->'push_subscription_ciphertext') <> 'string'
      or (p_invitation_payload->>'push_subscription_ciphertext') !~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]+$') then
    raise exception 'invalid_push_subscription_ciphertext' using errcode='22023';
  end if;
  v_id:=translate(rtrim(encode(extensions.gen_random_bytes(32),'base64'),'='),'+/','-_');
  v_hash:=extensions.digest(convert_to(v_id,'UTF8'),'sha256');
  insert into private.pairwise_invitation_bindings(token_hash,owner_id,invitation_payload)
  values(v_hash,p_owner_id,p_invitation_payload);
  return v_id;
end;
$_$;


ALTER FUNCTION "public"."create_pairwise_invitation_with_payload_v1"("p_owner_id" "uuid", "p_invitation_payload" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."fetch_pairwise_inbox_v1"("p_after_inbox_seq" bigint DEFAULT '-1'::integer, "p_limit" integer DEFAULT 500) RETURNS TABLE("message_id" bigint, "inbox_seq" bigint, "sender_surrogate" "text", "sender_seq" bigint, "payload" "jsonb", "created_at" timestamp with time zone)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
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
$$;


ALTER FUNCTION "public"."fetch_pairwise_inbox_v1"("p_after_inbox_seq" bigint, "p_limit" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_pairwise_invitation_payload_for_service_v1"("p_invitation_id" "text", "p_redeemer_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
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
$_$;


ALTER FUNCTION "public"."get_pairwise_invitation_payload_for_service_v1"("p_invitation_id" "text", "p_redeemer_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_pairwise_sender_heads_v1"() RETURNS TABLE("sender_surrogate" "text", "last_sender_seq" bigint)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare v_viewer_id uuid := auth.uid();
begin
  if v_viewer_id is null then raise exception 'authentication_required' using errcode = '28000'; end if;
  if coalesce(auth.jwt()->>'is_anonymous', 'false') <> 'true' then
    raise exception 'anonymous_user_required' using errcode = '42501';
  end if;
  return query
    select
      case when p.user_a = m.sender_id then p.user_a_surrogate_for_b else p.user_b_surrogate_for_a end,
      max(m.sender_seq)
    from private.pairwise_inbox_messages m
    join private.pairwise_contacts p
      on p.user_a = least(m.sender_id, m.recipient_id)
     and p.user_b = greatest(m.sender_id, m.recipient_id)
    where m.recipient_id = v_viewer_id
    group by 1;
end;
$$;


ALTER FUNCTION "public"."get_pairwise_sender_heads_v1"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_push_permission_key_for_service_v1"() RETURNS "text"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
declare v_secret text;
begin
  select decrypted_secret into v_secret from vault.decrypted_secrets
  where name='voicelink-push-permission-aes256gcm-v1' limit 1;
  if v_secret is null or v_secret !~ '^[0-9a-f]{64}$' then
    raise exception 'push_permission_key_unavailable' using errcode='55000';
  end if;
  return v_secret;
end;
$_$;


ALTER FUNCTION "public"."get_push_permission_key_for_service_v1"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."inspect_pairwise_invitation_for_service_v1"("p_invitation_id" "text", "p_redeemer_id" "uuid") RETURNS "text"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
declare
  v_owner uuid;
  v_surrogate text;
begin
  if p_redeemer_id is null or p_invitation_id is null or length(p_invitation_id)<>43
     or p_invitation_id !~ '^[A-Za-z0-9_-]{43}$' then
    raise exception 'invalid_invitation' using errcode='22023';
  end if;

  select b.owner_id into v_owner
    from private.pairwise_invitation_bindings b
    where b.token_hash=extensions.digest(convert_to(p_invitation_id,'UTF8'),'sha256');
  if v_owner is null then
    raise exception 'invitation_invalid_or_already_used' using errcode='P0001';
  end if;
  if v_owner=p_redeemer_id then
    raise exception 'cannot_redeem_own_invitation' using errcode='22023';
  end if;

  select case
    when p_redeemer_id=p.user_a then p.user_b_surrogate_for_a
    else p.user_a_surrogate_for_b
  end into v_surrogate
  from private.pairwise_contacts p
  where p.user_a=least(v_owner,p_redeemer_id)
    and p.user_b=greatest(v_owner,p_redeemer_id);

  return v_surrogate;
end;
$_$;


ALTER FUNCTION "public"."inspect_pairwise_invitation_for_service_v1"("p_invitation_id" "text", "p_redeemer_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."redeem_pairwise_invitation_for_service_v2"("p_invitation_id" "text", "p_redeemer_id" "uuid") RETURNS TABLE("owner_id" "uuid", "contact_surrogate" "text", "redeemer_surrogate_for_owner" "text", "invitation_payload" "jsonb", "pair_created" boolean, "local_is_canonical_a" boolean)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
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
  if p_redeemer_id is null or p_invitation_id is null or length(p_invitation_id) <> 43
     or p_invitation_id !~ '^[A-Za-z0-9_-]{43}$' then
    raise exception 'invalid_invitation' using errcode = '22023';
  end if;

  v_hash := extensions.digest(convert_to(p_invitation_id, 'UTF8'), 'sha256');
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
$_$;


ALTER FUNCTION "public"."redeem_pairwise_invitation_for_service_v2"("p_invitation_id" "text", "p_redeemer_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."resolve_pairwise_push_permission_target_v1"("p_sender_id" "uuid", "p_contact_surrogate" "text") RETURNS TABLE("recipient_id" "uuid")
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  if p_sender_id is null then
    raise exception 'authentication_required' using errcode='28000';
  end if;
  return query
  select r.peer_id
  from private.resolve_pairwise_contact_v1(p_sender_id,p_contact_surrogate) r;
end;
$$;


ALTER FUNCTION "public"."resolve_pairwise_push_permission_target_v1"("p_sender_id" "uuid", "p_contact_surrogate" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."submit_pairwise_message_v1"("p_contact_surrogate" "text", "p_sender_seq" bigint, "p_payload" "jsonb") RETURNS TABLE("message_id" bigint, "inbox_seq" bigint, "created_at" timestamp with time zone)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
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
$_$;


ALTER FUNCTION "public"."submit_pairwise_message_v1"("p_contact_surrogate" "text", "p_sender_seq" bigint, "p_payload" "jsonb") OWNER TO "postgres";

SET default_tablespace = '';

SET default_table_access_method = "heap";


CREATE TABLE IF NOT EXISTS "private"."pairwise_contacts" (
    "user_a" "uuid" NOT NULL,
    "user_b" "uuid" NOT NULL,
    "user_a_surrogate_for_b" "text" NOT NULL,
    "user_b_surrogate_for_a" "text" NOT NULL,
    CONSTRAINT "pairwise_contacts_distinct_users" CHECK (("user_a" < "user_b")),
    CONSTRAINT "pairwise_contacts_surrogate_a_for_b_format" CHECK (("user_a_surrogate_for_b" ~ '^[0-9a-f]{16}$'::"text")),
    CONSTRAINT "pairwise_contacts_surrogate_b_for_a_format" CHECK (("user_b_surrogate_for_a" ~ '^[0-9a-f]{16}$'::"text"))
);


ALTER TABLE "private"."pairwise_contacts" OWNER TO "postgres";


COMMENT ON TABLE "private"."pairwise_contacts" IS 'Canonical server-only pair relationships for the pairwise surrogate identity protocol. Client-facing RPCs expose only viewer-specific surrogates.';



CREATE TABLE IF NOT EXISTS "private"."pairwise_inbox_counters" (
    "recipient_id" "uuid" NOT NULL,
    "last_inbox_seq" bigint DEFAULT 0 NOT NULL,
    CONSTRAINT "pairwise_recipient_counters_last_seq_check" CHECK (("last_inbox_seq" >= 0))
);


ALTER TABLE "private"."pairwise_inbox_counters" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "private"."pairwise_inbox_messages" (
    "message_id" bigint NOT NULL,
    "sender_id" "uuid" NOT NULL,
    "recipient_id" "uuid" NOT NULL,
    "sender_seq" bigint NOT NULL,
    "inbox_seq" bigint NOT NULL,
    "payload" "jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "clock_timestamp"() NOT NULL,
    CONSTRAINT "pairwise_inbox_distinct_users" CHECK (("sender_id" <> "recipient_id")),
    CONSTRAINT "pairwise_inbox_inbox_seq_nonnegative" CHECK (("inbox_seq" >= 0)),
    CONSTRAINT "pairwise_inbox_messages_payload_check" CHECK ((("jsonb_typeof"("payload") = 'object'::"text") AND ("octet_length"(("payload")::"text") <= 65536))),
    CONSTRAINT "pairwise_inbox_sender_seq_nonnegative" CHECK (("sender_seq" >= 0))
);


ALTER TABLE "private"."pairwise_inbox_messages" OWNER TO "postgres";


COMMENT ON TABLE "private"."pairwise_inbox_messages" IS 'Durable pairwise inbox v2. Peer UUIDs are server-only; client-facing RPCs and Broadcast payloads expose only recipient-view surrogates.';



COMMENT ON COLUMN "private"."pairwise_inbox_messages"."sender_seq" IS 'Per-sender-to-recipient transport sequence; random uint24 start then increments by one.';



COMMENT ON COLUMN "private"."pairwise_inbox_messages"."inbox_seq" IS 'Recipient-wide Inbox pagination sequence; server-generated random uint24 start then increments by one.';



ALTER TABLE "private"."pairwise_inbox_messages" ALTER COLUMN "message_id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "private"."pairwise_inbox_messages_message_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "private"."pairwise_invitation_bindings" (
    "token_hash" "bytea" NOT NULL,
    "owner_id" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "clock_timestamp"() NOT NULL,
    "invitation_payload" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    CONSTRAINT "pairwise_invitation_bindings_token_hash_check" CHECK (("octet_length"("token_hash") = 32)),
    CONSTRAINT "pairwise_invitation_payload_object_check" CHECK (("jsonb_typeof"("invitation_payload") = 'object'::"text")),
    CONSTRAINT "pairwise_invitation_payload_size_check" CHECK (("char_length"(("invitation_payload")::"text") <= 128))
);


ALTER TABLE "private"."pairwise_invitation_bindings" OWNER TO "postgres";


COMMENT ON TABLE "private"."pairwise_invitation_bindings" IS 'Server-only one-time pairwise invitation hashes and redeemed pair bindings. Legacy invitation tokens are never stored or accepted here.';



CREATE TABLE IF NOT EXISTS "private"."pairwise_sender_counters" (
    "sender_id" "uuid" NOT NULL,
    "recipient_id" "uuid" NOT NULL,
    "last_sender_seq" bigint NOT NULL,
    CONSTRAINT "pairwise_sender_counter_distinct_users" CHECK (("sender_id" <> "recipient_id")),
    CONSTRAINT "pairwise_sender_counters_last_sender_seq_check" CHECK (("last_sender_seq" >= 0))
);


ALTER TABLE "private"."pairwise_sender_counters" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."diagnostic_sessions" (
    "id" bigint NOT NULL,
    "user_id" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "captured_at" timestamp with time zone NOT NULL,
    "app_version" "text",
    "metadata" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "app_log" "text" DEFAULT ''::"text" NOT NULL,
    "service_worker_log" "text" DEFAULT ''::"text" NOT NULL,
    CONSTRAINT "diagnostic_sessions_app_log_size" CHECK (("octet_length"("app_log") <= 65536)),
    CONSTRAINT "diagnostic_sessions_metadata_size" CHECK (("octet_length"(("metadata")::"text") <= 16384)),
    CONSTRAINT "diagnostic_sessions_sw_log_size" CHECK (("octet_length"("service_worker_log") <= 65536))
);


ALTER TABLE "public"."diagnostic_sessions" OWNER TO "postgres";


COMMENT ON TABLE "public"."diagnostic_sessions" IS 'Private per-user diagnostic snapshots uploaded when the VoiceLink diagnostics screen is opened. Contains technical logs and browser metadata only.';



ALTER TABLE "public"."diagnostic_sessions" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."diagnostic_sessions_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



ALTER TABLE ONLY "private"."pairwise_contacts"
    ADD CONSTRAINT "pairwise_contacts_pair_pk" PRIMARY KEY ("user_a", "user_b");



ALTER TABLE ONLY "private"."pairwise_inbox_messages"
    ADD CONSTRAINT "pairwise_inbox_inbox_seq_unique" UNIQUE ("recipient_id", "inbox_seq");



ALTER TABLE ONLY "private"."pairwise_inbox_messages"
    ADD CONSTRAINT "pairwise_inbox_messages_pkey" PRIMARY KEY ("message_id");



ALTER TABLE ONLY "private"."pairwise_inbox_messages"
    ADD CONSTRAINT "pairwise_inbox_sender_seq_unique" UNIQUE ("sender_id", "recipient_id", "sender_seq");



ALTER TABLE ONLY "private"."pairwise_invitation_bindings"
    ADD CONSTRAINT "pairwise_invitation_bindings_pkey" PRIMARY KEY ("token_hash");



ALTER TABLE ONLY "private"."pairwise_inbox_counters"
    ADD CONSTRAINT "pairwise_recipient_counters_pkey" PRIMARY KEY ("recipient_id");



ALTER TABLE ONLY "private"."pairwise_sender_counters"
    ADD CONSTRAINT "pairwise_sender_counters_pkey" PRIMARY KEY ("sender_id", "recipient_id");



ALTER TABLE ONLY "public"."diagnostic_sessions"
    ADD CONSTRAINT "diagnostic_sessions_pkey" PRIMARY KEY ("id");



CREATE INDEX "pairwise_inbox_cursor_idx" ON "private"."pairwise_inbox_messages" USING "btree" ("recipient_id", "inbox_seq");



CREATE INDEX "diagnostic_sessions_user_created_idx" ON "public"."diagnostic_sessions" USING "btree" ("user_id", "created_at" DESC);



CREATE OR REPLACE TRIGGER "pairwise_inbox_messages_broadcast_insert" AFTER INSERT OR UPDATE OF "payload" ON "private"."pairwise_inbox_messages" FOR EACH ROW EXECUTE FUNCTION "private"."broadcast_pairwise_inbox_message_v1"();



ALTER TABLE ONLY "private"."pairwise_contacts"
    ADD CONSTRAINT "pairwise_contacts_user_a_fkey" FOREIGN KEY ("user_a") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "private"."pairwise_contacts"
    ADD CONSTRAINT "pairwise_contacts_user_b_fkey" FOREIGN KEY ("user_b") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "private"."pairwise_inbox_messages"
    ADD CONSTRAINT "pairwise_inbox_messages_recipient_id_fkey" FOREIGN KEY ("recipient_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "private"."pairwise_inbox_messages"
    ADD CONSTRAINT "pairwise_inbox_messages_sender_id_fkey" FOREIGN KEY ("sender_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "private"."pairwise_invitation_bindings"
    ADD CONSTRAINT "pairwise_invitation_bindings_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "private"."pairwise_inbox_counters"
    ADD CONSTRAINT "pairwise_recipient_counters_recipient_id_fkey" FOREIGN KEY ("recipient_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "private"."pairwise_sender_counters"
    ADD CONSTRAINT "pairwise_sender_counters_recipient_id_fkey" FOREIGN KEY ("recipient_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "private"."pairwise_sender_counters"
    ADD CONSTRAINT "pairwise_sender_counters_sender_id_fkey" FOREIGN KEY ("sender_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."diagnostic_sessions"
    ADD CONSTRAINT "diagnostic_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE "private"."pairwise_contacts" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "private"."pairwise_inbox_counters" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "private"."pairwise_inbox_messages" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "private"."pairwise_invitation_bindings" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "private"."pairwise_sender_counters" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."diagnostic_sessions" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "diagnostic_sessions_insert_own" ON "public"."diagnostic_sessions" FOR INSERT TO "authenticated" WITH CHECK (("user_id" = ( SELECT "auth"."uid"() AS "uid")));



CREATE POLICY "diagnostic_sessions_select_own" ON "public"."diagnostic_sessions" FOR SELECT TO "authenticated" USING (("user_id" = ( SELECT "auth"."uid"() AS "uid")));



GRANT USAGE ON SCHEMA "public" TO "postgres";
GRANT USAGE ON SCHEMA "public" TO "anon";
GRANT USAGE ON SCHEMA "public" TO "authenticated";
GRANT USAGE ON SCHEMA "public" TO "service_role";



REVOKE ALL ON FUNCTION "private"."broadcast_pairwise_inbox_message_v1"() FROM PUBLIC;



GRANT ALL ON FUNCTION "private"."resolve_pairwise_contact_v1"("p_viewer_id" "uuid", "p_contact_surrogate" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."create_pairwise_invitation_with_payload_v1"("p_owner_id" "uuid", "p_invitation_payload" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."create_pairwise_invitation_with_payload_v1"("p_owner_id" "uuid", "p_invitation_payload" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."fetch_pairwise_inbox_v1"("p_after_inbox_seq" bigint, "p_limit" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."fetch_pairwise_inbox_v1"("p_after_inbox_seq" bigint, "p_limit" integer) TO "authenticated";



REVOKE ALL ON FUNCTION "public"."get_pairwise_invitation_payload_for_service_v1"("p_invitation_id" "text", "p_redeemer_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_pairwise_invitation_payload_for_service_v1"("p_invitation_id" "text", "p_redeemer_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_pairwise_sender_heads_v1"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_pairwise_sender_heads_v1"() TO "authenticated";



REVOKE ALL ON FUNCTION "public"."get_push_permission_key_for_service_v1"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_push_permission_key_for_service_v1"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."inspect_pairwise_invitation_for_service_v1"("p_invitation_id" "text", "p_redeemer_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."inspect_pairwise_invitation_for_service_v1"("p_invitation_id" "text", "p_redeemer_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."redeem_pairwise_invitation_for_service_v2"("p_invitation_id" "text", "p_redeemer_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."redeem_pairwise_invitation_for_service_v2"("p_invitation_id" "text", "p_redeemer_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."resolve_pairwise_push_permission_target_v1"("p_sender_id" "uuid", "p_contact_surrogate" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."resolve_pairwise_push_permission_target_v1"("p_sender_id" "uuid", "p_contact_surrogate" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."submit_pairwise_message_v1"("p_contact_surrogate" "text", "p_sender_seq" bigint, "p_payload" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."submit_pairwise_message_v1"("p_contact_surrogate" "text", "p_sender_seq" bigint, "p_payload" "jsonb") TO "authenticated";



GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "private"."pairwise_contacts" TO "service_role";



GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."diagnostic_sessions" TO "service_role";
GRANT SELECT,INSERT ON TABLE "public"."diagnostic_sessions" TO "authenticated";



GRANT SELECT,USAGE ON SEQUENCE "public"."diagnostic_sessions_id_seq" TO "authenticated";



ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "postgres";






ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "postgres";






ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLES TO "service_role";







