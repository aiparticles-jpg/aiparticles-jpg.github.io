-- Additive pairwise identity foundation. Existing UUID protocol and tables remain unchanged.
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- Provision one stable 256-bit derivation key in Vault. Never return its value.
do $block$
begin
  if not exists (
    select 1 from vault.decrypted_secrets
    where name = 'voicelink-pairwise-surrogate-hmac-v1'
  ) then
    perform vault.create_secret(
      encode(extensions.gen_random_bytes(32), 'hex'),
      'voicelink-pairwise-surrogate-hmac-v1',
      'Server-only HMAC key for VoiceLink v1 pairwise contact surrogates and conversation contexts.'
    );
  end if;
end;
$block$;

create or replace function private.derive_pairwise_surrogate_v1(
  p_viewer_id uuid,
  p_subject_id uuid
)
returns text
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_secret text;
  v_key bytea;
  v_message text;
begin
  if p_viewer_id is null or p_subject_id is null or p_viewer_id = p_subject_id then
    raise exception 'invalid_pairwise_identity_input' using errcode = '22023';
  end if;

  select decrypted_secret into v_secret
  from vault.decrypted_secrets
  where name = 'voicelink-pairwise-surrogate-hmac-v1'
  limit 1;

  if v_secret is null or v_secret !~ '^[0-9a-f]{64}$' then
    raise exception 'pairwise_surrogate_key_unavailable' using errcode = '55000';
  end if;

  v_key := decode(v_secret, 'hex');
  v_message := 'voicelink:contact-surrogate:v1:' ||
    p_viewer_id::text || ':' || p_subject_id::text;

  return encode(
    extensions.hmac(convert_to(v_message, 'UTF8'), v_key, 'sha256'),
    'hex'
  );
end;
$function$;

create or replace function private.derive_conversation_context_v1(
  p_user_a uuid,
  p_user_b uuid
)
returns text
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_secret text;
  v_key bytea;
  v_message text;
begin
  if p_user_a is null or p_user_b is null or p_user_a = p_user_b then
    raise exception 'invalid_conversation_context_input' using errcode = '22023';
  end if;

  select decrypted_secret into v_secret
  from vault.decrypted_secrets
  where name = 'voicelink-pairwise-surrogate-hmac-v1'
  limit 1;

  if v_secret is null or v_secret !~ '^[0-9a-f]{64}$' then
    raise exception 'pairwise_surrogate_key_unavailable' using errcode = '55000';
  end if;

  v_key := decode(v_secret, 'hex');
  v_message := 'voicelink:conversation-context:v1:' ||
    least(p_user_a, p_user_b)::text || ':' ||
    greatest(p_user_a, p_user_b)::text;

  return encode(
    extensions.hmac(convert_to(v_message, 'UTF8'), v_key, 'sha256'),
    'hex'
  );
end;
$function$;

revoke all on function private.derive_pairwise_surrogate_v1(uuid, uuid) from public, anon, authenticated;
revoke all on function private.derive_conversation_context_v1(uuid, uuid) from public, anon, authenticated;

-- The only client-facing read returns the caller's own view of authorized contacts.
-- Real peer UUIDs never leave this SECURITY DEFINER boundary.
create or replace function public.get_pairwise_contacts_v1()
returns table (
  contact_surrogate text,
  conversation_context text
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
    private.derive_conversation_context_v1(l.user_a, l.user_b)
  from public.links l
  where l.user_a = v_viewer_id or l.user_b = v_viewer_id
  order by 1;
end;
$function$;

revoke all on function public.get_pairwise_contacts_v1() from public, anon, authenticated;
grant execute on function public.get_pairwise_contacts_v1() to authenticated;

comment on function public.get_pairwise_contacts_v1() is
  'Returns only the caller-specific HMAC contact surrogate and pair-scoped conversation context for existing links; never returns peer Auth UUIDs.';
