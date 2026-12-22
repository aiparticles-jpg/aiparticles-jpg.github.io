-- Also remove diagnostic rows that retained only shortened contact-surrogate prefixes.
create or replace function public.delete_pairwise_contact_v1(
  p_contact_surrogate text,
  p_key_fingerprint text default null
)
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
  if p_key_fingerprint is not null and p_key_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid_pairwise_key_fingerprint' using errcode = '22023';
  end if;

  select p.user_a, p.user_b, p.user_a_surrogate_for_b, p.user_b_surrogate_for_a
    into v_user_a, v_user_b, v_surrogate_a, v_surrogate_b
  from private.pairwise_contacts p
  where (p.user_a = v_user_id and p.user_b_surrogate_for_a = p_contact_surrogate)
     or (p.user_b = v_user_id and p.user_a_surrogate_for_b = p_contact_surrogate)
  for update;

  if not found then
    delete from public.diagnostic_sessions d
    where d.user_id = v_user_id
      and (
        pg_catalog.strpos(coalesce(d.metadata::text, ''), p_contact_surrogate) > 0
        or pg_catalog.strpos(coalesce(d.metadata::text, ''), pg_catalog.left(p_contact_surrogate, 8)) > 0
        or pg_catalog.strpos(coalesce(d.app_log, ''), p_contact_surrogate) > 0
        or pg_catalog.strpos(coalesce(d.app_log, ''), pg_catalog.left(p_contact_surrogate, 8)) > 0
        or pg_catalog.strpos(coalesce(d.service_worker_log, ''), p_contact_surrogate) > 0
        or pg_catalog.strpos(coalesce(d.service_worker_log, ''), pg_catalog.left(p_contact_surrogate, 8)) > 0
        or (p_key_fingerprint is not null and (
          pg_catalog.strpos(coalesce(d.metadata::text, ''), p_key_fingerprint) > 0
          or pg_catalog.strpos(coalesce(d.app_log, ''), p_key_fingerprint) > 0
          or pg_catalog.strpos(coalesce(d.service_worker_log, ''), p_key_fingerprint) > 0
        ))
      );
    return true;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_user_a::text || ':' || v_user_b::text, 0)
  );

  delete from private.pairwise_inbox_messages m
  where (m.sender_id = v_user_a and m.recipient_id = v_user_b)
     or (m.sender_id = v_user_b and m.recipient_id = v_user_a);

  delete from private.pairwise_sender_counters c
  where (c.sender_id = v_user_a and c.recipient_id = v_user_b)
     or (c.sender_id = v_user_b and c.recipient_id = v_user_a);

  delete from realtime.messages rm
  where rm.topic in ('inbox:' || v_user_a::text, 'inbox:' || v_user_b::text)
    and (
      rm.payload #>> '{record,sender_surrogate}' = v_surrogate_a
      or rm.payload #>> '{record,sender_surrogate}' = v_surrogate_b
      or pg_catalog.strpos(rm.payload::text, v_surrogate_a) > 0
      or pg_catalog.strpos(rm.payload::text, v_surrogate_b) > 0
    );

  delete from public.diagnostic_sessions d
  where d.user_id in (v_user_a, v_user_b)
    and (
      pg_catalog.strpos(coalesce(d.metadata::text, ''), v_surrogate_a) > 0
      or pg_catalog.strpos(coalesce(d.metadata::text, ''), pg_catalog.left(v_surrogate_a, 8)) > 0
      or pg_catalog.strpos(coalesce(d.metadata::text, ''), v_surrogate_b) > 0
      or pg_catalog.strpos(coalesce(d.metadata::text, ''), pg_catalog.left(v_surrogate_b, 8)) > 0
      or pg_catalog.strpos(coalesce(d.app_log, ''), v_surrogate_a) > 0
      or pg_catalog.strpos(coalesce(d.app_log, ''), pg_catalog.left(v_surrogate_a, 8)) > 0
      or pg_catalog.strpos(coalesce(d.app_log, ''), v_surrogate_b) > 0
      or pg_catalog.strpos(coalesce(d.app_log, ''), pg_catalog.left(v_surrogate_b, 8)) > 0
      or pg_catalog.strpos(coalesce(d.service_worker_log, ''), v_surrogate_a) > 0
      or pg_catalog.strpos(coalesce(d.service_worker_log, ''), pg_catalog.left(v_surrogate_a, 8)) > 0
      or pg_catalog.strpos(coalesce(d.service_worker_log, ''), v_surrogate_b) > 0
      or pg_catalog.strpos(coalesce(d.service_worker_log, ''), pg_catalog.left(v_surrogate_b, 8)) > 0
      or (p_key_fingerprint is not null and (
        pg_catalog.strpos(coalesce(d.metadata::text, ''), p_key_fingerprint) > 0
        or pg_catalog.strpos(coalesce(d.app_log, ''), p_key_fingerprint) > 0
        or pg_catalog.strpos(coalesce(d.service_worker_log, ''), p_key_fingerprint) > 0
      ))
    );

  delete from private.pairwise_contacts p
  where p.user_a = v_user_a and p.user_b = v_user_b;
  return true;
end;
$function$;

revoke all on function public.delete_pairwise_contact_v1(text, text) from public, anon, authenticated;
grant execute on function public.delete_pairwise_contact_v1(text, text) to authenticated;
