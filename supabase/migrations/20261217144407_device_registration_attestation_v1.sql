create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table if not exists private.device_registrations (
  user_id uuid primary key references auth.users(id) on delete cascade,
  subscription_id uuid not null unique,
  registered_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp()
);
alter table private.device_registrations enable row level security;
revoke all on table private.device_registrations from public, anon, authenticated;

create table if not exists private.device_registration_nonces (
  nonce uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  subscription_id uuid not null,
  issued_at timestamptz not null,
  consumed_at timestamptz not null default clock_timestamp()
);
alter table private.device_registration_nonces enable row level security;
revoke all on table private.device_registration_nonces from public, anon, authenticated;

create or replace function public.register_device_attestation(p_attestation text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_parts text[];
  v_payload jsonb;
  v_secret text;
  v_signature bytea;
  v_expected_signature bytea;
  v_user_id uuid;
  v_subscription_id uuid;
  v_nonce uuid;
  v_issued_at_ms bigint;
  v_now_ms bigint;
  v_inserted integer;
begin
  if auth.uid() is null then
    raise exception 'authentication_required' using errcode = '28000';
  end if;
  if p_attestation is null or length(p_attestation) > 2048 then
    raise exception 'invalid_attestation' using errcode = '22023';
  end if;
  v_parts := string_to_array(p_attestation, '.');
  if array_length(v_parts, 1) <> 2 or v_parts[1] = '' or v_parts[2] !~ '^[A-Za-z0-9_-]{43}$' then
    raise exception 'invalid_attestation' using errcode = '22023';
  end if;
  select decrypted_secret into v_secret
  from vault.decrypted_secrets
  where name = 'voicelink-device-attestation-hmac-v1'
  limit 1;
  if v_secret is null or octet_length(v_secret) < 32 then
    raise exception 'device_attestation_secret_unavailable' using errcode = '55000';
  end if;
  begin
    v_payload := convert_from(
      decode(translate(v_parts[1], '-_', '+/') || repeat('=', (4 - length(v_parts[1]) % 4) % 4), 'base64'),
      'UTF8'
    )::jsonb;
    v_signature := decode(
      translate(v_parts[2], '-_', '+/') || repeat('=', (4 - length(v_parts[2]) % 4) % 4),
      'base64'
    );
  exception when others then
    raise exception 'invalid_attestation_encoding' using errcode = '22023';
  end;
  if jsonb_typeof(v_payload) <> 'object'
     or jsonb_object_length(v_payload) <> 7
     or not (v_payload ?& array['v','purpose','aud','user_id','subscription_id','issued_at','nonce'])
     or v_payload->>'v' <> '1'
     or v_payload->>'purpose' <> 'voicelink-device-registration'
     or v_payload->>'aud' <> 'supabase-device-registration'
     or (v_payload->>'user_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     or (v_payload->>'subscription_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     or (v_payload->>'nonce') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     or (v_payload->>'issued_at') !~ '^[0-9]{13}$' then
    raise exception 'invalid_attestation_payload' using errcode = '22023';
  end if;
  v_user_id := (v_payload->>'user_id')::uuid;
  v_subscription_id := (v_payload->>'subscription_id')::uuid;
  v_nonce := (v_payload->>'nonce')::uuid;
  v_issued_at_ms := (v_payload->>'issued_at')::bigint;
  v_now_ms := floor(extract(epoch from clock_timestamp()) * 1000)::bigint;
  if v_user_id <> auth.uid() then
    raise exception 'attestation_user_mismatch' using errcode = '42501';
  end if;
  if v_issued_at_ms < v_now_ms - 300000 or v_issued_at_ms > v_now_ms + 30000 then
    raise exception 'attestation_expired' using errcode = '22023';
  end if;
  v_expected_signature := extensions.hmac(v_parts[1], v_secret, 'sha256');
  if octet_length(v_signature) <> octet_length(v_expected_signature) or v_signature <> v_expected_signature then
    raise exception 'invalid_attestation_signature' using errcode = '22023';
  end if;
  insert into private.device_registration_nonces(nonce, user_id, subscription_id, issued_at)
  values (v_nonce, v_user_id, v_subscription_id, to_timestamp(v_issued_at_ms / 1000.0))
  on conflict (nonce) do nothing;
  get diagnostics v_inserted = row_count;
  if v_inserted <> 1 then
    raise exception 'attestation_replayed' using errcode = '23505';
  end if;
  insert into private.device_registrations(user_id, subscription_id)
  values (v_user_id, v_subscription_id)
  on conflict (user_id) do update
    set subscription_id = excluded.subscription_id, updated_at = clock_timestamp();
  return jsonb_build_object('ok', true, 'registered', true);
end;
$function$;
revoke all on function public.register_device_attestation(text) from public, anon, authenticated;
grant execute on function public.register_device_attestation(text) to authenticated;
comment on function public.register_device_attestation(text) is
  'Registers the caller-owned OneSignal device after verifying a short-lived Render HMAC attestation; replay-protected by a one-time nonce.';
